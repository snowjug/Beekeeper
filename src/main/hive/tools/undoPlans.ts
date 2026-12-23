/**
 * How the steps of the tools that change something that Beekeeper can put back are put back (see `ToolUndo`): what each one reads before the step, and the receipt
 * that it makes of the step after it. A receipt is made only when it can be told what the step did: a step that changed nothing, or whose change cannot be told apart
 * from another one made at the same time, has none, and the question about the step does not say that it can be undone. What a step did to the notes and the timers
 * is told by its own calls (`watch`): the note or the timer that its call made or took away is the one that the call returned, whatever others came or went while the
 * question waited and the step ran.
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
      ...(notes.assertReadable === undefined
        ? {}
        : { assertReadable: () => notes.assertReadable?.() }),
      deleteLast: () => {
        const note = notes.deleteLast();
        if (note !== null) seen.took?.(note);
        return note;
      },
      clear: () => notes.clear(),
    },
  };
}

/** The services as a step is given them, with each timer, alarm or reminder that its own calls set told to `made`. */
function timing(services: CommandServices, made: (timer: TimerRecord) => void): CommandServices {
  const { timers } = services;
  const told = (timer: TimerRecord): TimerRecord => {
    made(timer);
    return timer;
  };
  return {
    ...services,
    timers: {
      startTimer: (options) => told(timers.startTimer(options)),
      schedule: (options) => told(timers.schedule(options)),
      list: () => timers.list(),
      ...(timers.assertReadable === undefined
        ? {}
        : { assertReadable: () => timers.assertReadable?.() }),
      cancel: (id) => timers.cancel(id),
      cancelAll: () => timers.cancelAll(),
      onFire: (listener) => timers.onFire(listener),
    },
  };
}

const whole = (state: VolumeState): VolumeState => ({
  percent: Math.round(state.percent),
  muted: state.muted,
  ...(state.device === undefined ? {} : { device: state.device }),
});

/** The services as a step is given them, with what each of its own calls of `names` said that it left told to `heard`. Nothing else of them changes. */
function hearing(
  services: CommandServices,
  names: readonly string[],
  heard: (left: unknown) => void,
): CommandServices {
  const system = new Proxy(services.system, {
    get(object, key) {
      const value: unknown = Reflect.get(object, key, object);
      if (typeof key !== 'string' || !names.includes(key) || typeof value !== 'function') {
        return value;
      }
      const call = value as (...args: unknown[]) => Promise<unknown>;
      return async (...args: unknown[]): Promise<unknown> => {
        const left = await call.apply(object, args);
        heard(left);
        return left;
      };
    },
  });
  return { ...services, system };
}

const VOLUME_CALLS = ['setVolume', 'adjustVolume', 'setMuted', 'restoreVolume'] as const;

/** The volume as the step began, and what its own call said that it left (`watch`). */
type VolumeRead = VolumeState & { left?: VolumeState };

export const volumeUndo: ToolUndo<VolumeRead> = {
  rereadAtStart: true,
  before: async (services) => ({ ...(await services.system.getVolume()) }),
  watch: (before, services) =>
    hearing(services, VOLUME_CALLS, (left) => {
      before.left = left as VolumeState;
    }),
  receipt: async (before, services, signal) => {
    const after = before.left ?? (await services.system.getVolume());
    // What is read once the task was stopped may be what a later task made of it: then only what the step's own call said is kept.
    if (before.left === undefined && signal.aborted) return null;
    const was = whole(before);
    const now = whole(after);
    // Another device became the default while the step ran: what it did cannot be told.
    if (was.device !== now.device) return null;
    if (was.percent === now.percent && was.muted === now.muted) return null;
    return { kind: 'volume', data: { before: was, after: now } };
  },
};

export const brightnessUndo: ToolUndo<{ was: number; left?: number }> = {
  rereadAtStart: true,
  // A display that has no software brightness (a desktop monitor) gives none: there is nothing to put back.
  before: async (services) => {
    const was = await services.system.getBrightness();
    return was === null ? null : { was };
  },
  watch: (before, services) =>
    hearing(services, ['setBrightness'], (left) => {
      before.left = left as number;
    }),
  receipt: async (before, services, signal) => {
    const after = before.left ?? (await services.system.getBrightness());
    if (before.left === undefined && signal.aborted) return null;
    if (after === null || Math.round(after) === Math.round(before.was)) return null;
    return {
      kind: 'brightness',
      data: { before: Math.round(before.was), after: Math.round(after) },
    };
  },
};

/** A timer, an alarm or a reminder that was set: the one that the step's own call returned, and not one that the user set meanwhile. A step that set none, or more than one, leaves nothing. */
export const timerUndo: ToolUndo<{ made: TimerRecord[] }> = {
  before: () => Promise.resolve({ made: [] }),
  watch: (before, services) => timing(services, (timer) => before.made.push(timer)),
  receipt: (before) => {
    const [only, ...more] = before.made;
    return Promise.resolve(
      only === undefined || more.length > 0
        ? null
        : { kind: 'timer-started', data: { timerId: only.id } },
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

/**
 * What puts back the changes that the register of what can be undone keeps (see `RollbackRegistry`), for the effects that the commands have: the volume, the
 * brightness, a note that was added or removed, a timer that was set. They go through the same services as the commands, and each one first looks at whether the
 * thing is as the step left it. The effects on files have no handler here: they are put back by whoever moves the files.
 */
import type { UndoHandlers } from '../guardian/rollback';
import type { CommandServices } from '../commands/types';

export type UndoServices = Pick<CommandServices, 'system' | 'notes' | 'timers'>;

export function createUndoHandlers(services: () => UndoServices): UndoHandlers {
  return {
    volume: {
      verify: async ({ after }) => {
        const now = await services().system.getVolume();
        return Math.round(now.percent) === after.percent && now.muted === after.muted
          ? 'as-left'
          : 'changed';
      },
      undo: async ({ before }, signal) => {
        const { system } = services();
        await system.setVolume(before.percent, signal);
        await system.setMuted(before.muted, signal);
      },
    },

    brightness: {
      verify: async ({ after }) => {
        const now = await services().system.getBrightness();
        if (now === null) return 'gone';
        return Math.round(now) === after ? 'as-left' : 'changed';
      },
      undo: async ({ before }, signal) => {
        await services().system.setBrightness(before, signal);
      },
    },

    // A note is taken away by taking away the newest one, so it is put back only while it is the newest.
    'note-added': {
      verify: ({ noteId }) => {
        const { notes } = services().notes.list();
        if (notes[0]?.id === noteId) return Promise.resolve('as-left');
        return Promise.resolve(notes.some((note) => note.id === noteId) ? 'changed' : 'gone');
      },
      undo: ({ noteId }) => {
        const { notes } = services();
        // Looked at again in the same turn as the note is taken away: nothing can be added between the two.
        if (notes.list(undefined, 1).notes[0]?.id !== noteId) {
          return Promise.reject(new Error('The note is not the newest any more.'));
        }
        notes.deleteLast();
        return Promise.resolve();
      },
    },

    // What was written again is a note of its own: nothing that is there now stands in its way.
    'note-removed': {
      verify: () => Promise.resolve('as-left'),
      undo: ({ text }) => {
        services().notes.add(text);
        return Promise.resolve();
      },
    },

    'timer-started': {
      verify: ({ timerId }) =>
        Promise.resolve(
          services()
            .timers.list()
            .some((timer) => timer.id === timerId)
            ? 'as-left'
            : 'gone',
        ),
      undo: ({ timerId }) => {
        if (!services().timers.cancel(timerId)) {
          return Promise.reject(new Error('The timer could not be cancelled.'));
        }
        return Promise.resolve();
      },
    },
  };
}

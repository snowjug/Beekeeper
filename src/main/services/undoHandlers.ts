/**
 * What puts back the changes that the register of what can be undone keeps (see `RollbackRegistry`), for the effects that the commands have: the volume, the
 * brightness, a note that was added or removed, a timer that was set. They go through the same services as the commands, and each one first looks at whether the
 * thing is as the step left it. The effects on files have no handler here: they are put back by whoever moves the files.
 *
 * Every call that changes something is held to read-only mode as it is made, as it is for the commands (`guardForReadOnly`): the register looks at the mode before it
 * begins, but an undo takes a while (the volume is read and set by a helper of Windows, in two calls), and the mode can come on in that time.
 */
import { guardForReadOnly } from '../assistant/readOnlyServices';
import type { UndoHandlers } from '../guardian/rollback';
import type { CommandServices } from '../commands/types';
import { MAX_NOTES } from './notes';

/** A change that is made at once, as the register asks for it (a promise): one that is refused (read-only mode) or that fails rejects, and nothing is thrown before it has returned. */
function atOnce(change: () => void): Promise<void> {
  return new Promise<void>((resolve) => {
    change();
    resolve();
  });
}

export function createUndoHandlers(
  services: () => CommandServices,
  isReadOnly: () => boolean,
): UndoHandlers {
  const held = (): CommandServices => guardForReadOnly(services(), isReadOnly);

  return {
    volume: {
      verify: async ({ before, after }) => {
        const now = await services().system.getVolume();
        const level = Math.round(now.percent);
        // As the step left it, or half way back: the level is put back and the mute is not yet (a stop came between the two settings), and what is left is still for the undo to do.
        const asLeft = level === after.percent && now.muted === after.muted;
        const halfWay = level === before.percent && now.muted === after.muted;
        return asLeft || halfWay ? 'as-left' : 'changed';
      },
      undo: async ({ before }, signal) => {
        const { system } = held();
        // The level is set only when it is not back already, so that a second try does not set it again for nothing (the helper of Windows unmutes whenever it sets a level).
        const now = await system.getVolume();
        if (Math.round(now.percent) !== before.percent) {
          await system.setVolume(before.percent, signal);
        }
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
        await held().system.setBrightness(before, signal);
      },
    },

    // A note is taken away by taking away the newest one, so it is put back only while it is the newest.
    'note-added': {
      verify: ({ noteId }) => {
        const { notes } = services().notes.list();
        if (notes[0]?.id === noteId) return Promise.resolve('as-left');
        return Promise.resolve(notes.some((note) => note.id === noteId) ? 'changed' : 'gone');
      },
      undo: ({ noteId }) =>
        atOnce(() => {
          const { notes } = held();
          // Looked at again in the same turn as the note is taken away: nothing can be added between the two.
          if (notes.list(undefined, 1).notes[0]?.id !== noteId) {
            throw new Error('The note is not the newest any more.');
          }
          notes.deleteLast();
        }),
    },

    // What was written again is a note of its own: nothing that is there now stands in its way, unless the notes are full. A new note would then push the oldest one out, and that is
    // a note that nobody asked to put back: the count is looked at in the same turn as the note is written.
    'note-removed': {
      verify: () => Promise.resolve('as-left'),
      undo: ({ text }) =>
        atOnce(() => {
          const { notes } = held();
          if (notes.list(undefined, 1).total >= MAX_NOTES) throw new Error('The notes are full.');
          notes.add(text);
        }),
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
      undo: ({ timerId }) =>
        atOnce(() => {
          if (!held().timers.cancel(timerId)) throw new Error('The timer could not be cancelled.');
        }),
    },
  };
}

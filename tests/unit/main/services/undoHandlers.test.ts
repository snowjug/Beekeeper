import { describe, expect, it } from 'vitest';
import { createUndoHandlers } from '@main/services/undoHandlers';
import { MAX_NOTES, createNotesService, emptyNotesFile } from '@main/services/notes';
import { memoryStore } from '../commands/productivity/fakes';
import { createWorld } from '../../support/undoWorld';

const signal = new AbortController().signal;

function setup() {
  const world = createWorld();
  // Read-only mode, as Guardian has it: asked at every call that the handlers make.
  const mode = { on: false };
  const handlers = createUndoHandlers(
    () => world.services,
    () => mode.on,
  );
  return { world, handlers, mode };
}

describe('putting back the volume', () => {
  it('looks at the volume and the mute, and says that it is as the step left it, or that it is not', async () => {
    const { world, handlers } = setup();
    const data = { before: { percent: 65, muted: false }, after: { percent: 40, muted: false } };
    expect(await handlers.volume?.verify(data, signal)).toBe('as-left');
    world.state.volume = { percent: 41, muted: false };
    expect(await handlers.volume?.verify(data, signal)).toBe('changed');
    world.state.volume = { percent: 40, muted: true };
    expect(await handlers.volume?.verify(data, signal)).toBe('changed');
  });

  it('sets the volume and the mute back with one call, and ends what it is doing when the undo is stopped: the call is given a signal that ends with the signal of the undo', async () => {
    const { world, handlers } = setup();
    world.state.volume = { percent: 10, muted: true };
    const stopped = new AbortController();
    const given: Array<AbortSignal | undefined> = [];
    world.spies.restoreVolume.mockImplementationOnce((back, own?: AbortSignal) => {
      world.state.volume = { ...back };
      given.push(own);
      return Promise.resolve({ ...world.state.volume });
    });

    await handlers.volume?.undo(
      { before: { percent: 65, muted: false }, after: { percent: 10, muted: true } },
      stopped.signal,
    );
    expect(world.state.volume).toEqual({ percent: 65, muted: false });

    // The stop that comes while the call is under way reaches the signal that the call was given.
    world.spies.restoreVolume.mockImplementationOnce((back, own?: AbortSignal) => {
      stopped.abort();
      given.push(own);
      world.state.volume = { ...back };
      return Promise.resolve({ ...world.state.volume });
    });
    await handlers.volume?.undo(
      { before: { percent: 30, muted: false }, after: { percent: 65, muted: false } },
      stopped.signal,
    );
    expect(given.map((own) => own?.aborted)).toEqual([false, true]);
    // Never the two settings apart: what is muted is not heard on the way back.
    expect(world.spies.setVolume).not.toHaveBeenCalled();
    expect(world.spies.setMuted).not.toHaveBeenCalled();
  });

  // c-docs 222911 F3, c-adv 192104 F6: a state half way back was taken for the step's own even when no undo had begun, and the user's later change was undone.
  it('takes a state on the way back for the user’s own change unless a try was begun', async () => {
    const { world, handlers } = setup();
    world.state.volume = { percent: 65, muted: true };
    const data = { before: { percent: 65, muted: false }, after: { percent: 40, muted: true } };
    expect(await handlers.volume?.verify(data, signal)).toBe('changed');
    expect(await handlers.volume?.verify(data, signal, { interrupted: false })).toBe('changed');

    world.state.volume = { percent: 65, muted: false };
    const muted = { before: { percent: 65, muted: true }, after: { percent: 20, muted: false } };
    expect(await handlers.volume?.verify(muted, signal)).toBe('changed');
  });

  // The helper mutes first when it was muted, and unmutes last when it was not: that is what a try that was cut off can leave.
  it.each([
    ['unmuted before, the level back and the mute not yet', false, { percent: 65, muted: true }],
    ['unmuted before, all of it back', false, { percent: 65, muted: false }],
    ['unmuted before, nothing done', false, { percent: 40, muted: true }],
    ['muted before, muted and the level not yet', true, { percent: 40, muted: true }],
    ['muted before, all of it back', true, { percent: 65, muted: true }],
  ])('goes on from what a cut off try left: %s', async (_what, wasMuted, now) => {
    const { world, handlers } = setup();
    const data = {
      before: { percent: 65, muted: wasMuted },
      after: { percent: 40, muted: true },
    };
    world.state.volume = now;
    expect(await handlers.volume?.verify(data, signal, { interrupted: true })).toBe('as-left');
  });

  it.each([
    ['another level', false, { percent: 50, muted: true }],
    ['unmuted before, the mute gone and the level not back', false, { percent: 40, muted: false }],
    ['muted before, unmuted on the way', true, { percent: 65, muted: false }],
  ])('leaves it when a cut off try cannot have left that: %s', async (_what, wasMuted, now) => {
    const { world, handlers } = setup();
    const data = {
      before: { percent: 65, muted: wasMuted },
      after: { percent: 40, muted: true },
    };
    world.state.volume = now;
    expect(await handlers.volume?.verify(data, signal, { interrupted: true })).toBe('changed');
  });

  // c-win 161107 F4: the default device can change, and each has a volume of its own.
  it('leaves another playback device alone, even when its volume is what the step left', async () => {
    const { world, handlers } = setup();
    const data = {
      before: { percent: 65, muted: false, device: 'speakers' },
      after: { percent: 40, muted: false, device: 'speakers' },
    };
    world.state.volume = { percent: 40, muted: false, device: 'headphones' };
    expect(await handlers.volume?.verify(data, signal)).toBe('changed');
    expect(await handlers.volume?.verify(data, signal, { interrupted: true })).toBe('changed');
    world.state.volume = { percent: 40, muted: false, device: 'speakers' };
    expect(await handlers.volume?.verify(data, signal)).toBe('as-left');
  });
});

describe('putting back the brightness', () => {
  it('says that the thing is gone when the display has no brightness, and compares otherwise', async () => {
    const { world, handlers } = setup();
    world.state.brightness = 30;
    expect(await handlers.brightness?.verify({ before: 70, after: 30 }, signal)).toBe('as-left');
    world.state.brightness = 31;
    expect(await handlers.brightness?.verify({ before: 70, after: 30 }, signal)).toBe('changed');
    world.state.brightness = null;
    expect(await handlers.brightness?.verify({ before: 70, after: 30 }, signal)).toBe('gone');
  });

  it('sets it back', async () => {
    const { world, handlers } = setup();
    world.state.brightness = 30;
    await handlers.brightness?.undo({ before: 70, after: 30 }, signal);
    expect(world.state.brightness).toBe(70);
  });
});

describe('putting back a note that was added', () => {
  it('is as left while the note is the newest, changed when a newer one stands before it, and gone when it is not there', async () => {
    const { world, handlers } = setup();
    const note = world.services.notes.add('mine');
    expect(await handlers['note-added']?.verify({ noteId: note.id }, signal)).toBe('as-left');
    world.services.notes.add('someone else');
    expect(await handlers['note-added']?.verify({ noteId: note.id }, signal)).toBe('changed');
    expect(await handlers['note-added']?.verify({ noteId: 'nothing' }, signal)).toBe('gone');
  });

  it('takes away the newest note when it is that note', async () => {
    const { world, handlers } = setup();
    const note = world.services.notes.add('mine');
    await handlers['note-added']?.undo({ noteId: note.id }, signal);
    expect(world.state.notes).toEqual([]);
  });

  it('takes away nothing when a newer note came in between: it is not the note that it is asked about', async () => {
    const { world, handlers } = setup();
    const note = world.services.notes.add('mine');
    world.services.notes.add('newer');
    await expect(handlers['note-added']?.undo({ noteId: note.id }, signal)).rejects.toThrow(
      'not the newest',
    );
    expect(world.state.notes.map((entry) => entry.text)).toEqual(['newer', 'mine']);
  });
});

describe('putting back a note that was removed', () => {
  it('writes the words again as a note of their own', async () => {
    const { world, handlers } = setup();
    expect(await handlers['note-removed']?.verify({ text: 'keep me' }, signal)).toBe('as-left');
    await handlers['note-removed']?.undo({ text: 'keep me' }, signal);
    expect(world.state.notes.map((note) => note.text)).toEqual(['keep me']);
  });

  it('writes nothing when the notes are full, as a new note would push the oldest one out: every note that is there stays', async () => {
    const world = createWorld();
    const notes = createNotesService({ store: memoryStore(emptyNotesFile) });
    for (let index = 0; index < MAX_NOTES; index += 1) notes.add(`note ${index}`);
    const handlers = createUndoHandlers(
      () => ({ ...world.services, notes }),
      () => false,
    );

    await expect(
      handlers['note-removed']?.undo({ text: 'the one that was removed' }, signal),
    ).rejects.toThrow('full');
    expect(notes.list().total).toBe(MAX_NOTES);
    expect(notes.list('note 0').notes.map((note) => note.text)).toContain('note 0');
    expect(notes.list('the one that was removed').total).toBe(0);

    // With room for it, it is written again, and no note is lost.
    notes.deleteLast();
    await handlers['note-removed']?.undo({ text: 'the one that was removed' }, signal);
    expect(notes.list().total).toBe(MAX_NOTES);
    expect(notes.list('the one that was removed').total).toBe(1);
    expect(notes.list('note 0').notes.map((note) => note.text)).toContain('note 0');
  });
});

describe('putting back a timer that was set', () => {
  it('cancels it while it runs, and says that it is gone when it is not there any more', async () => {
    const { world, handlers } = setup();
    const timer = world.services.timers.startTimer({ durationMs: 60_000 });
    expect(await handlers['timer-started']?.verify({ timerId: timer.id }, signal)).toBe('as-left');
    await handlers['timer-started']?.undo({ timerId: timer.id }, signal);
    expect(world.state.timers).toEqual([]);
    expect(await handlers['timer-started']?.verify({ timerId: timer.id }, signal)).toBe('gone');
    await expect(handlers['timer-started']?.undo({ timerId: timer.id }, signal)).rejects.toThrow(
      'could not be cancelled',
    );
  });
});

describe('what has no handler here', () => {
  it('leaves the moves of files to whoever moves them', () => {
    expect(
      createUndoHandlers(
        () => setup().world.services,
        () => false,
      )['file-moved'],
    ).toBeUndefined();
  });
});

describe('putting back while read-only mode is on, or comes on', () => {
  it('changes nothing, whatever it puts back, and still looks at how it stands', async () => {
    const { world, handlers, mode } = setup();
    const note = world.services.notes.add('mine');
    const timer = world.services.timers.startTimer({ durationMs: 60_000 });
    world.state.volume = { percent: 10, muted: true };
    world.state.brightness = 30;
    mode.on = true;

    await expect(
      handlers.volume?.undo(
        { before: { percent: 65, muted: false }, after: { percent: 10, muted: true } },
        signal,
      ),
    ).rejects.toThrow('Read-only');
    await expect(handlers.brightness?.undo({ before: 70, after: 30 }, signal)).rejects.toThrow(
      'Read-only',
    );
    await expect(handlers['note-added']?.undo({ noteId: note.id }, signal)).rejects.toThrow(
      'Read-only',
    );
    await expect(handlers['note-removed']?.undo({ text: 'again' }, signal)).rejects.toThrow(
      'Read-only',
    );
    await expect(handlers['timer-started']?.undo({ timerId: timer.id }, signal)).rejects.toThrow(
      'Read-only',
    );

    expect(world.state.volume).toEqual({ percent: 10, muted: true });
    expect(world.state.brightness).toBe(30);
    expect(world.state.notes.map((entry) => entry.text)).toEqual(['mine']);
    expect(world.state.timers).toHaveLength(1);
    // Looking changes nothing, so it goes on.
    expect(
      await handlers.volume?.verify(
        { before: { percent: 65, muted: false }, after: { percent: 10, muted: true } },
        signal,
      ),
    ).toBe('as-left');
  });

  it('ends the call that puts the volume back when the mode comes on while it is made: what it had not done is left', async () => {
    const { world, handlers, mode } = setup();
    world.state.volume = { percent: 10, muted: true };
    world.spies.restoreVolume.mockImplementationOnce(
      (back, own?: AbortSignal) =>
        new Promise((_resolve, reject) => {
          world.state.volume = { ...world.state.volume, percent: back.percent };
          own?.addEventListener('abort', () => reject(own.reason as Error));
          mode.on = true;
        }),
    );

    await expect(
      handlers.volume?.undo(
        { before: { percent: 65, muted: false }, after: { percent: 10, muted: true } },
        signal,
      ),
    ).rejects.toThrow('Read-only');

    expect(world.state.volume).toEqual({ percent: 65, muted: true });
  });
});

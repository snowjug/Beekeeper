import { describe, expect, it } from 'vitest';
import { createUndoHandlers } from '@main/services/undoHandlers';
import { createWorld } from '../../support/undoWorld';

const signal = new AbortController().signal;

function setup() {
  const world = createWorld();
  const handlers = createUndoHandlers(() => world.services);
  return { world, handlers };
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

  it('sets the volume and the mute back, with the signal of the undo', async () => {
    const { world, handlers } = setup();
    world.state.volume = { percent: 10, muted: true };
    await handlers.volume?.undo(
      { before: { percent: 65, muted: false }, after: { percent: 10, muted: true } },
      signal,
    );
    expect(world.state.volume).toEqual({ percent: 65, muted: false });
    expect(world.spies.setVolume).toHaveBeenCalledWith(65, signal);
    expect(world.spies.setMuted).toHaveBeenCalledWith(false, signal);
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
    expect(createUndoHandlers(() => setup().world.services)['file-moved']).toBeUndefined();
  });
});

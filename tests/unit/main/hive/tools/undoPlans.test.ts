import { describe, expect, it } from 'vitest';
import type { NoteItem } from '@shared/cards';
import type { TimerRecord } from '@main/commands/types';
import {
  brightnessUndo,
  noteAddedUndo,
  noteRemovedUndo,
  timerUndo,
  volumeUndo,
} from '@main/hive/tools/undoPlans';
import { createWorld } from '../../../support/undoWorld';

const signal = new AbortController().signal;

describe('what a step of the volume leaves', () => {
  it('reads the volume before, and makes a receipt of what changed, in whole numbers', async () => {
    const world = createWorld();
    const before = await volumeUndo.before(world.services, signal);
    expect(before).toEqual({ percent: 40, muted: false });
    world.state.volume = { percent: 19.6, muted: true };
    expect(
      await volumeUndo.receipt(before ?? { percent: 0, muted: false }, world.services, signal),
    ).toEqual({
      kind: 'volume',
      data: { before: { percent: 40, muted: false }, after: { percent: 20, muted: true } },
    });
  });

  it('makes none when nothing changed', async () => {
    const world = createWorld();
    const before = await volumeUndo.before(world.services, signal);
    expect(
      await volumeUndo.receipt(before ?? { percent: 0, muted: false }, world.services, signal),
    ).toBeNull();
  });
});

describe('what a step of the brightness leaves', () => {
  it('has nothing to put back on a display that has no brightness, before or after', async () => {
    const world = createWorld();
    world.state.brightness = null;
    expect(await brightnessUndo.before(world.services, signal)).toBeNull();
    expect(await brightnessUndo.receipt({ was: 60 }, world.services, signal)).toBeNull();
  });

  it('makes a receipt of the change, and none when nothing changed', async () => {
    const world = createWorld();
    const before = (await brightnessUndo.before(world.services, signal)) ?? { was: 0 };
    expect(await brightnessUndo.receipt(before, world.services, signal)).toBeNull();
    world.state.brightness = 20;
    expect(await brightnessUndo.receipt(before, world.services, signal)).toEqual({
      kind: 'brightness',
      data: { before: 60, after: 20 },
    });
  });
});

describe('what a step that sets a timer leaves', () => {
  /** The services as the step is given them: what its own calls set is seen, and the receipt is made from that. */
  const stepOf = (world: ReturnType<typeof createWorld>, before: { made: TimerRecord[] }) =>
    timerUndo.watch?.(before, world.services) ?? world.services;

  it('makes a receipt of the timer that its own call set, though the user set another meanwhile', async () => {
    const world = createWorld();
    world.services.timers.startTimer({ durationMs: 1000 });
    const before = (await timerUndo.before(world.services, signal)) ?? { made: [] };
    const step = stepOf(world, before);
    world.services.timers.startTimer({ durationMs: 3000 });
    const added = step.timers.schedule({ at: 1_900_000_000_000, label: 'Alarm', type: 'alarm' });
    expect(await timerUndo.receipt(before, world.services, signal)).toEqual({
      kind: 'timer-started',
      data: { timerId: added.id },
    });
  });

  it('makes none when its call set no timer (it did not work), though another appeared, or when it set more than one', async () => {
    const world = createWorld();
    const before = (await timerUndo.before(world.services, signal)) ?? { made: [] };
    const step = stepOf(world, before);
    world.services.timers.startTimer({ durationMs: 1000 });
    expect(await timerUndo.receipt(before, world.services, signal)).toBeNull();
    step.timers.startTimer({ durationMs: 2000 });
    step.timers.startTimer({ durationMs: 3000 });
    expect(await timerUndo.receipt(before, world.services, signal)).toBeNull();
  });
});

describe('what a step that writes a note leaves', () => {
  /** The services as the step is given them: what its own calls do is seen, and the receipt is made from that. */
  const stepOf = (world: ReturnType<typeof createWorld>, before: { wrote: NoteItem[] }) =>
    noteAddedUndo.watch?.(before, world.services) ?? world.services;

  it('makes a receipt of the note that its own call wrote, and none when the call wrote nothing', async () => {
    const world = createWorld();
    world.services.notes.add('first');
    const before = (await noteAddedUndo.before(world.services, signal)) ?? { wrote: [] };
    const step = stepOf(world, before);
    expect(await noteAddedUndo.receipt(before, world.services, signal)).toBeNull();
    const added = step.notes.add('second');
    expect(await noteAddedUndo.receipt(before, world.services, signal)).toEqual({
      kind: 'note-added',
      data: { noteId: added.id },
    });
  });

  it('keeps to the note of the step when another note is written right after it, and to none when it wrote more than one', async () => {
    const world = createWorld();
    const before = (await noteAddedUndo.before(world.services, signal)) ?? { wrote: [] };
    const step = stepOf(world, before);
    const added = step.notes.add('mine');
    world.services.notes.add('someone else, a moment later');
    expect(await noteAddedUndo.receipt(before, world.services, signal)).toEqual({
      kind: 'note-added',
      data: { noteId: added.id },
    });
    step.notes.add('and another of mine');
    expect(await noteAddedUndo.receipt(before, world.services, signal)).toBeNull();
  });

  it('leaves the rest of the services as they are, and the notes of the step as the notes are', async () => {
    const world = createWorld();
    const before = (await noteAddedUndo.before(world.services, signal)) ?? { wrote: [] };
    const step = stepOf(world, before);
    expect(step.system).toBe(world.services.system);
    expect(step.timers).toBe(world.services.timers);
    step.notes.add('one');
    step.notes.add('two');
    expect(step.notes.list().notes.map((note) => note.text)).toEqual(['two', 'one']);
    expect(step.notes.list('one').notes.map((note) => note.text)).toEqual(['one']);
    expect(step.notes.list(undefined, 1)).toMatchObject({ notes: [{ text: 'two' }], total: 2 });
    expect(step.notes.deleteLast()).toMatchObject({ text: 'two' });
    expect(step.notes.clear()).toBe(1);
    expect(world.state.notes).toEqual([]);
  });
});

describe('what a step that deletes the last note leaves', () => {
  const stepOf = (world: ReturnType<typeof createWorld>, before: { took: NoteItem[] }) =>
    noteRemovedUndo.watch?.(before, world.services) ?? world.services;

  it('has nothing to put back when there is no note', async () => {
    const world = createWorld();
    expect(await noteRemovedUndo.before(world.services, signal)).toBeNull();
  });

  it('makes a receipt with the words of the note that its own call took away, and none while it took away nothing', async () => {
    const world = createWorld();
    world.services.notes.add('gone soon');
    const before = (await noteRemovedUndo.before(world.services, signal)) ?? { took: [] };
    const step = stepOf(world, before);
    expect(await noteRemovedUndo.receipt(before, world.services, signal)).toBeNull();
    step.notes.deleteLast();
    expect(await noteRemovedUndo.receipt(before, world.services, signal)).toEqual({
      kind: 'note-removed',
      data: { text: 'gone soon' },
    });
  });

  it('makes a receipt of the note that went, and not of the one that was the newest when the step was asked about, when notes came in meanwhile', async () => {
    const world = createWorld();
    world.services.notes.add('original');
    const before = (await noteRemovedUndo.before(world.services, signal)) ?? { took: [] };
    const step = stepOf(world, before);
    world.services.notes.add('middle');
    world.services.notes.add('actually deleted');
    step.notes.deleteLast();
    expect(await noteRemovedUndo.receipt(before, world.services, signal)).toEqual({
      kind: 'note-removed',
      data: { text: 'actually deleted' },
    });
  });

  it('makes none when the call found no note to take away, though one was there when the step was asked about', async () => {
    const world = createWorld();
    world.services.notes.add('there at first');
    const before = (await noteRemovedUndo.before(world.services, signal)) ?? { took: [] };
    const step = stepOf(world, before);
    world.services.notes.clear();
    expect(step.notes.deleteLast()).toBeNull();
    expect(await noteRemovedUndo.receipt(before, world.services, signal)).toBeNull();
  });

  it('makes none when its calls took away more than one note: one note cannot stand for both', async () => {
    const world = createWorld();
    world.services.notes.add('one');
    world.services.notes.add('two');
    const before = (await noteRemovedUndo.before(world.services, signal)) ?? { took: [] };
    const step = stepOf(world, before);
    step.notes.deleteLast();
    expect(await noteRemovedUndo.receipt(before, world.services, signal)).toMatchObject({
      data: { text: 'two' },
    });
    step.notes.deleteLast();
    expect(await noteRemovedUndo.receipt(before, world.services, signal)).toBeNull();
  });
});

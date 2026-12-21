import { describe, expect, it } from 'vitest';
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
    expect(await brightnessUndo.receipt(60, world.services, signal)).toBeNull();
  });

  it('makes a receipt of the change, and none when nothing changed', async () => {
    const world = createWorld();
    const before = (await brightnessUndo.before(world.services, signal)) ?? 0;
    expect(await brightnessUndo.receipt(before, world.services, signal)).toBeNull();
    world.state.brightness = 20;
    expect(await brightnessUndo.receipt(before, world.services, signal)).toEqual({
      kind: 'brightness',
      data: { before: 60, after: 20 },
    });
  });
});

describe('what a step that sets a timer leaves', () => {
  it('makes a receipt of the one timer that is new', async () => {
    const world = createWorld();
    world.services.timers.startTimer({ durationMs: 1000 });
    const before = (await timerUndo.before(world.services, signal)) ?? new Set<string>();
    const added = world.services.timers.startTimer({ durationMs: 5000 });
    expect(await timerUndo.receipt(before, world.services, signal)).toEqual({
      kind: 'timer-started',
      data: { timerId: added.id },
    });
  });

  it('makes none when no timer is new, or when more than one is (it cannot be told which was this step\u2019s)', async () => {
    const world = createWorld();
    const before = (await timerUndo.before(world.services, signal)) ?? new Set<string>();
    expect(await timerUndo.receipt(before, world.services, signal)).toBeNull();
    world.services.timers.startTimer({ durationMs: 1000 });
    world.services.timers.startTimer({ durationMs: 2000 });
    expect(await timerUndo.receipt(before, world.services, signal)).toBeNull();
  });
});

describe('what a step that writes a note leaves', () => {
  it('makes a receipt of the note that is new, and none when the newest note is the one that was there', async () => {
    const world = createWorld();
    world.services.notes.add('first');
    const before = (await noteAddedUndo.before(world.services, signal)) ?? { newest: null };
    expect(await noteAddedUndo.receipt(before, world.services, signal)).toBeNull();
    const added = world.services.notes.add('second');
    expect(await noteAddedUndo.receipt(before, world.services, signal)).toEqual({
      kind: 'note-added',
      data: { noteId: added.id },
    });
  });

  it('knows the first note on an empty list', async () => {
    const world = createWorld();
    const before = (await noteAddedUndo.before(world.services, signal)) ?? { newest: 'x' };
    expect(before).toEqual({ newest: null });
    const added = world.services.notes.add('first');
    expect(await noteAddedUndo.receipt(before, world.services, signal)).toMatchObject({
      data: { noteId: added.id },
    });
  });
});

describe('what a step that deletes the last note leaves', () => {
  it('has nothing to put back when there is no note', async () => {
    const world = createWorld();
    expect(await noteRemovedUndo.before(world.services, signal)).toBeNull();
  });

  it('makes a receipt with the words of the note that went, and none when it is still there', async () => {
    const world = createWorld();
    world.services.notes.add('gone soon');
    const before = (await noteRemovedUndo.before(world.services, signal)) ?? { id: '', text: '' };
    expect(await noteRemovedUndo.receipt(before, world.services, signal)).toBeNull();
    world.services.notes.deleteLast();
    expect(await noteRemovedUndo.receipt(before, world.services, signal)).toEqual({
      kind: 'note-removed',
      data: { text: 'gone soon' },
    });
  });
});

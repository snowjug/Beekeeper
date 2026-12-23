/**
 * A small world that the commands and the undo both act on: the volume, the brightness, the notes and the timers keep what they were told, so that a step of a tool
 * changes it and the undo of that step is seen to put it back. The services are the ones of the fake services of the commands, with these four made stateful.
 */
import { vi, type Mock } from 'vitest';
import type { NoteItem } from '@shared/cards';
import type { AnyCommandModule, CommandServices, TimerRecord } from '@main/commands/types';
import type { SystemApi, VolumeState } from '@main/system/types';
import { createFakeServices, createFakeSystem, NOW } from '../main/commands/helpers';

export interface World {
  state: {
    volume: VolumeState;
    brightness: number | null;
    notes: NoteItem[];
    timers: TimerRecord[];
  };
  services: CommandServices;
  /** The calls of the system layer that a test may ask about (they are the spies that the services are made of). */
  spies: {
    getVolume: Mock<SystemApi['getVolume']>;
    setVolume: Mock<SystemApi['setVolume']>;
    setMuted: Mock<SystemApi['setMuted']>;
    restoreVolume: Mock<SystemApi['restoreVolume']>;
  };
}

export function createWorld(commands: readonly AnyCommandModule[] = []): World {
  const state: World['state'] = {
    volume: { percent: 40, muted: false },
    brightness: 60,
    notes: [],
    timers: [],
  };
  let counter = 0;
  const volume = (): VolumeState => ({ ...state.volume });
  const spies: World['spies'] = {
    getVolume: vi.fn<SystemApi['getVolume']>(() => Promise.resolve(volume())),
    // As the helper of Windows does: a level above zero that is set also unmutes.
    setVolume: vi.fn<SystemApi['setVolume']>((percent: number) => {
      state.volume = { ...state.volume, percent, muted: state.volume.muted && percent === 0 };
      return Promise.resolve(volume());
    }),
    setMuted: vi.fn<SystemApi['setMuted']>((muted: boolean) => {
      state.volume = { ...state.volume, muted };
      return Promise.resolve(volume());
    }),
    restoreVolume: vi.fn<SystemApi['restoreVolume']>((back) => {
      if (back.device !== undefined && back.device !== state.volume.device) {
        return Promise.reject(new Error('The playback device has changed.'));
      }
      state.volume = { ...state.volume, percent: back.percent, muted: back.muted };
      return Promise.resolve(volume());
    }),
  };
  const system = createFakeSystem({
    getVolume: spies.getVolume,
    setVolume: spies.setVolume,
    adjustVolume: vi.fn((delta: number) => {
      const percent = Math.min(100, Math.max(0, state.volume.percent + delta));
      state.volume = { ...state.volume, percent, muted: state.volume.muted && delta <= 0 };
      return Promise.resolve(volume());
    }),
    setMuted: spies.setMuted,
    restoreVolume: spies.restoreVolume,
    getBrightness: vi.fn(() => Promise.resolve(state.brightness)),
    setBrightness: vi.fn((percent: number) => {
      state.brightness = percent;
      return Promise.resolve(percent);
    }),
  });
  const notes: CommandServices['notes'] = {
    add: vi.fn((text: string) => {
      counter += 1;
      const note = { id: `note-${counter}`, text, createdAt: NOW.getTime() + counter };
      state.notes = [note, ...state.notes];
      return { ...note };
    }),
    list: vi.fn((query?: string, limit?: number) => {
      const matches = state.notes.filter(
        (note) => query === undefined || note.text.toLowerCase().includes(query.toLowerCase()),
      );
      const shown = limit === undefined ? matches : matches.slice(0, limit);
      return { notes: shown.map((note) => ({ ...note })), total: matches.length };
    }),
    deleteLast: vi.fn(() => {
      const [latest, ...rest] = state.notes;
      if (latest === undefined) return null;
      state.notes = rest;
      return { ...latest };
    }),
    clear: vi.fn(() => {
      const count = state.notes.length;
      state.notes = [];
      return count;
    }),
  };
  const record = (
    type: TimerRecord['type'],
    label: string,
    durationMs: number,
    endsAt: number,
  ): TimerRecord => {
    counter += 1;
    const made: TimerRecord = {
      id: `timer-${counter}`,
      type,
      label,
      durationMs,
      startedAt: NOW.getTime(),
      endsAt,
      state: 'running',
    };
    state.timers = [...state.timers, made];
    return { ...made };
  };
  const timers: CommandServices['timers'] = {
    startTimer: vi.fn((options: { durationMs: number; label?: string }) =>
      record(
        'timer',
        options.label ?? 'Timer',
        options.durationMs,
        NOW.getTime() + options.durationMs,
      ),
    ),
    schedule: vi.fn((options: { at: number; label: string; type: 'reminder' | 'alarm' }) =>
      record(options.type, options.label, options.at - NOW.getTime(), options.at),
    ),
    list: vi.fn(() => state.timers.map((timer) => ({ ...timer }))),
    cancel: vi.fn((id: string) => {
      const had = state.timers.some((timer) => timer.id === id);
      state.timers = state.timers.filter((timer) => timer.id !== id);
      return had;
    }),
    cancelAll: vi.fn(() => {
      const count = state.timers.length;
      state.timers = [];
      return count;
    }),
    onFire: vi.fn(() => () => undefined),
  };
  return { state, spies, services: createFakeServices(commands, { system, notes, timers }) };
}

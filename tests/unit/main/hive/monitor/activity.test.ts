import { describe, expect, it, vi } from 'vitest';
import type { TaskView } from '@shared/hive/task';
import { MAX_RECORDS } from '@shared/hive/monitor';
import { RECENT_RECORDS } from '@shared/hive/activity';
import { HiveActivity } from '@main/hive/monitor/activity';

// AG-16: the history of the tasks, kept for the session. A task is recorded only if it was admitted while the history was on and no private session was, and nothing has happened since that makes
// what it is a record of something that was not to be kept: a private session (seen to begin or to end), the switch turned off, or a clear.

function setup() {
  const mode = { enabled: true, isPrivate: false };
  const changed = vi.fn();
  const activity = new HiveActivity({
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
    changed,
  });
  return { activity, mode, changed };
}

let counter = 0;
const finished = (extra: Partial<TaskView> = {}): TaskView => {
  counter += 1;
  return {
    id: `task-${counter}`,
    instruction: 'Zq7instruction',
    state: 'succeeded',
    steps: [{ id: 's1', tool: 'x', summary: 'Zq7summary', state: 'done', at: 1_100 }],
    startedAt: 1_000 + counter,
    endedAt: 2_000 + counter,
    ...extra,
  };
};

describe('the admission of a task to the history', () => {
  it('is refused, with nothing to record, when the history is off or a private session is on', () => {
    const { activity, mode } = setup();
    mode.enabled = false;
    expect(activity.recording()).toBeNull();
    mode.enabled = true;
    mode.isPrivate = true;
    expect(activity.recording()).toBeNull();
    mode.isPrivate = false;
    expect(activity.recording()).toBeTypeOf('function');
  });

  it('records a task that is over, once, as numbers, and says that the history changed', () => {
    const { activity, changed } = setup();
    const record = activity.recording();
    const view = finished();

    record?.(view);
    record?.(view);

    expect(activity.kept()).toBe(1);
    const { recent } = activity.snapshot([]);
    expect(recent).toHaveLength(1);
    expect(recent[0]?.id).toBe(view.id);
    expect(JSON.stringify(recent)).not.toContain('Zq7');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('records nothing of a task that is not over, and does not fail', () => {
    const { activity } = setup();
    const record = activity.recording();
    expect(() => record?.(finished({ state: 'running' }))).not.toThrow();
    expect(activity.kept()).toBe(0);
  });

  it('is asked again when the task is over: a private session that is on, or a switch that is off, keeps it out', () => {
    const { activity, mode } = setup();
    const first = activity.recording();
    mode.isPrivate = true;
    first?.(finished());
    expect(activity.kept()).toBe(0);

    mode.isPrivate = false;
    const second = activity.recording();
    mode.enabled = false;
    second?.(finished());
    expect(activity.kept()).toBe(0);
  });

  it.each([
    [
      'a private session that began and ended while the task ran',
      (mode: { enabled: boolean; isPrivate: boolean }, activity: HiveActivity) => {
        mode.isPrivate = true;
        activity.modeChanged();
        mode.isPrivate = false;
        activity.modeChanged();
      },
    ],
    [
      'a switch that was turned off and on again while the task ran',
      (mode: { enabled: boolean; isPrivate: boolean }, activity: HiveActivity) => {
        mode.enabled = false;
        activity.modeChanged();
        mode.enabled = true;
        activity.modeChanged();
      },
    ],
    [
      'a change that cannot be said to be either (told, and nothing seen to have changed)',
      (_mode: { enabled: boolean; isPrivate: boolean }, activity: HiveActivity) => {
        activity.modeChanged();
      },
    ],
  ])(
    'keeps out a task that was admitted before %s, though everything is as it was at its end',
    (_what, happen) => {
      const { activity, mode } = setup();
      const record = activity.recording();
      happen(mode, activity);
      record?.(finished());
      expect(activity.kept()).toBe(0);
    },
  );

  it('keeps a task that was admitted after the change, and one that no change touched', () => {
    const { activity, mode } = setup();
    const before = activity.recording();
    mode.isPrivate = true;
    activity.modeChanged();
    mode.isPrivate = false;
    activity.modeChanged();
    const after = activity.recording();

    before?.(finished());
    after?.(finished());

    expect(activity.kept()).toBe(1);
  });
});

describe('clearing the history', () => {
  it('empties it, says how many records it held, and keeps out the task that was admitted before it and ends after', () => {
    const { activity, changed } = setup();
    activity.recording()?.(finished());
    activity.recording()?.(finished());
    const waiting = activity.recording();
    changed.mockClear();

    expect(activity.clear()).toBe(2);

    expect(activity.kept()).toBe(0);
    expect(changed).toHaveBeenCalledTimes(1);
    waiting?.(finished());
    expect(activity.kept()).toBe(0);
    // What is admitted after it is recorded as before.
    activity.recording()?.(finished());
    expect(activity.kept()).toBe(1);
  });

  it('works while the history is off and while a private session is on: erasing is never refused', () => {
    const { activity, mode } = setup();
    activity.recording()?.(finished());
    mode.enabled = false;
    mode.isPrivate = true;
    expect(activity.clear()).toBe(1);
    expect(activity.kept()).toBe(0);
  });
});

describe('what the history keeps', () => {
  it('is the newest records, as many as are kept, and the figures are of all of them', () => {
    const { activity } = setup();
    for (let at = 0; at < MAX_RECORDS + 5; at += 1) activity.recording()?.(finished());

    expect(activity.kept()).toBe(MAX_RECORDS);
    const snapshot = activity.snapshot([]);
    expect(snapshot.recent).toHaveLength(RECENT_RECORDS);
    expect(snapshot.kept).toBe(MAX_RECORDS);
    expect(snapshot.roles[0]).toMatchObject({ role: 'queen', tasks: MAX_RECORDS });
    // Newest first.
    const times = snapshot.recent.map((record) => record.endedAt);
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });

  it('says whether it is being kept, and whether a private session is on, as it is at each look', () => {
    const { activity, mode } = setup();
    expect(activity.snapshot([])).toMatchObject({ recording: true, private: false });
    mode.enabled = false;
    expect(activity.snapshot([])).toMatchObject({ recording: false, private: false });
    mode.enabled = true;
    mode.isPrivate = true;
    expect(activity.snapshot([])).toMatchObject({ recording: false, private: true });
  });

  it('gives each snapshot a number that grows, and the tasks that it is given', () => {
    const { activity } = setup();
    const tasks = [{ private: true as const, id: 'private' as const, state: 'running' as const }];
    const one = activity.snapshot(tasks);
    const two = activity.snapshot([]);
    expect(two.revision).toBeGreaterThan(one.revision);
    expect(one.tasks).toEqual(tasks);
    expect(two.tasks).toEqual([]);
  });

  it('is not changed by what the one who asked does to the snapshot', () => {
    const { activity } = setup();
    activity.recording()?.(finished());
    const snapshot = activity.snapshot([]);
    snapshot.recent.pop();
    expect(activity.snapshot([]).recent).toHaveLength(1);
  });
});

describe('what the history tells of a change', () => {
  it('is not broken by one who is told and throws', () => {
    const mode = { enabled: true, isPrivate: false };
    const activity = new HiveActivity({
      enabled: () => mode.enabled,
      isPrivate: () => mode.isPrivate,
      changed: () => {
        throw new Error('the page broke');
      },
    });
    expect(() => activity.recording()?.(finished())).not.toThrow();
    expect(activity.kept()).toBe(1);
    expect(() => activity.clear()).not.toThrow();
  });
});

// "Clear history" is for what is kept of the tasks that ended as well: the list that the bar and the page show is let go with the records.
describe('what is forgotten with the records', () => {
  it('is told to let go of the tasks that ended when the history is cleared, and every time', () => {
    const forget = vi.fn();
    const activity = new HiveActivity({ enabled: () => true, isPrivate: () => false, forget });
    activity.clear();
    activity.clear();
    expect(forget).toHaveBeenCalledTimes(2);
  });

  it('clears the records and tells that it did, though what is to be forgotten cannot be', () => {
    const changed = vi.fn();
    const forget = vi.fn(() => {
      throw new Error('the manager is gone');
    });
    const activity = new HiveActivity({
      enabled: () => true,
      isPrivate: () => false,
      forget,
      changed,
    });
    activity.recording()?.(finished());
    expect(activity.kept()).toBe(1);

    expect(() => activity.clear()).not.toThrow();

    expect(activity.kept()).toBe(0);
    expect(changed).toHaveBeenCalled();
  });

  it('forgets nothing but the records when it is not told what else to forget', () => {
    const { activity } = setup();
    activity.recording()?.(finished());
    expect(activity.clear()).toBe(1);
  });
});

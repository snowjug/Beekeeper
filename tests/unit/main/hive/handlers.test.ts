import { describe, expect, it, vi } from 'vitest';
import type { ActivitySnapshot } from '@shared/hive/activity';
import type { TaskView } from '@shared/hive/task';
import { HIVE_EVENTS, HIVE_INVOKE } from '@shared/ipc/areas/hive.channels';
import { canInvoke, canReceive, EVENT_CHANNELS, INVOKE_CHANNELS } from '@shared/ipc/channels';
import { validateInvoke } from '@main/ipc/validate';
import { registerHiveHandlers } from '@main/hive/handlers';

type Handler = (input: unknown, context: { role: string; sender: { id: number } }) => unknown;

const OTHERS = [
  'settings',
  'circle',
  'edgeGlow',
  'onboarding',
  'worker',
  'studio',
  'pin',
  'dictation',
];

const VIEW: TaskView = {
  id: 't1',
  instruction: 'open the report',
  state: 'running',
  steps: [],
  startedAt: 1,
};

const SNAPSHOT: ActivitySnapshot = {
  revision: 7,
  recording: true,
  private: false,
  tasks: [],
  recent: [],
  roles: [],
  kept: 0,
};

/** What the bar steers and hears of, and what only Settings is told (AG-15). */
const BAR_CHANNELS = ['hive:control', 'hive:amend', 'hive:answer', 'hive:tasks'];
const SETTINGS_CHANNELS = ['hive:activity', 'hive:clearActivity', 'hive:kept'] as const;

function setup() {
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  const control = vi.fn((_taskId: string, _action: string) => true);
  const amend = vi.fn((_taskId: string, _text: string) => true);
  const answer = vi.fn((_taskId: string, _questionId: number, _text: string | null) => true);
  const list = vi.fn((): TaskView[] => [VIEW]);
  const kept = vi.fn(() => 4);
  const held = vi.fn(() => 2);
  const snapshot = vi.fn((): ActivitySnapshot => SNAPSHOT);
  const clear = vi.fn((): ActivitySnapshot => ({ ...SNAPSHOT, revision: 8 }));
  registerHiveHandlers({
    router: router as never,
    manager: { control, amend, answer, list },
    monitor: { snapshot, clear, kept, held },
  });
  const call = (channel: string, input?: unknown): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(input, { role: 'assistant', sender: { id: 1 } });
  };
  return { handlers, control, amend, answer, list, snapshot, clear, kept, held, call };
}

describe('the IPC of the Queen', () => {
  it('has a handler for every channel of its area, and for nothing else', () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual(Object.keys(HIVE_INVOKE).sort());
    expect(Object.keys(HIVE_INVOKE).sort()).toEqual([...BAR_CHANNELS, ...SETTINGS_CHANNELS].sort());
    for (const channel of Object.keys(HIVE_INVOKE)) {
      expect(Object.keys(INVOKE_CHANNELS)).toContain(channel);
    }
    expect(Object.keys(HIVE_EVENTS).sort()).toEqual(['hive:activityChanged', 'hive:task']);
    for (const channel of Object.keys(HIVE_EVENTS)) {
      expect(Object.keys(EVENT_CHANNELS)).toContain(channel);
    }
  });

  it('is for the bar alone: no other window may steer a task or hear about one', () => {
    for (const channel of BAR_CHANNELS) {
      expect(canInvoke('assistant', channel), channel).toBe(true);
      for (const role of [...OTHERS, 'settings'])
        expect(canInvoke(role as never, channel), `${role} ${channel}`).toBe(false);
    }
    expect(canReceive('assistant', 'hive:task')).toBe(true);
    for (const role of [...OTHERS, 'settings'])
      expect(canReceive(role as never, 'hive:task'), role).toBe(false);
  });

  it('shows what the Hive does and has done to Settings alone: not to the bar, and to no other window', () => {
    for (const channel of SETTINGS_CHANNELS) {
      expect(canInvoke('settings', channel), channel).toBe(true);
      for (const role of ['assistant', ...OTHERS.filter((role) => role !== 'settings')])
        expect(canInvoke(role as never, channel), `${role} ${channel}`).toBe(false);
    }
    expect(canReceive('settings', 'hive:activityChanged')).toBe(true);
    for (const role of ['assistant', ...OTHERS.filter((role) => role !== 'settings')])
      expect(canReceive(role as never, 'hive:activityChanged'), role).toBe(false);
  });

  it('takes a task, and one of the three controls, and nothing else', () => {
    for (const action of ['pause', 'resume', 'cancel']) {
      expect(validateInvoke('hive:control', { taskId: 't1', action }).ok, action).toBe(true);
    }
    for (const bad of [
      { taskId: 't1', action: 'delete' },
      { taskId: 't1', action: 'PAUSE' },
      { taskId: '', action: 'pause' },
      { taskId: 'x'.repeat(81), action: 'pause' },
      { taskId: 't1' },
      { action: 'pause' },
      { taskId: 't1', action: 'pause', force: true },
      undefined,
    ]) {
      expect(validateInvoke('hive:control', bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('takes a change of the request of one to 500 characters, trimmed', () => {
    expect(validateInvoke('hive:amend', { taskId: 't1', text: '  to Sam  ' })).toEqual({
      ok: true,
      data: { taskId: 't1', text: 'to Sam' },
    });
    expect(validateInvoke('hive:amend', { taskId: 't1', text: 'x'.repeat(500) }).ok).toBe(true);
    for (const bad of [
      { taskId: 't1', text: '   ' },
      { taskId: 't1', text: 'x'.repeat(501) },
      { taskId: 't1', text: 7 },
      { text: 'to Sam' },
    ]) {
      expect(validateInvoke('hive:amend', bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('takes an answer of up to 500 characters, or null for a question turned down, with the number of the question', () => {
    for (const text of ['priya@example.com', '', null, 'x'.repeat(500)]) {
      expect(
        validateInvoke('hive:answer', { taskId: 't1', questionId: 1, text }).ok,
        String(text),
      ).toBe(true);
    }
    for (const bad of [
      { taskId: 't1', questionId: 1, text: 'x'.repeat(501) },
      { taskId: 't1', questionId: 1 },
      { taskId: 't1', questionId: 1, text: 5 },
      // An answer says which question it is for: one that does not is not passed on.
      { taskId: 't1', text: 'yes' },
      { taskId: 't1', questionId: 0, text: 'yes' },
      { taskId: 't1', questionId: -1, text: 'yes' },
      { taskId: 't1', questionId: 1.5, text: 'yes' },
      { taskId: 't1', questionId: '1', text: 'yes' },
    ]) {
      expect(validateInvoke('hive:answer', bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('takes no payload to list the tasks', () => {
    expect(validateInvoke('hive:tasks', undefined).ok).toBe(true);
    expect(validateInvoke('hive:tasks', { all: true }).ok).toBe(false);
  });

  it('takes no payload to show what the Hive does, to clear what it did, nor to count the records', () => {
    for (const channel of SETTINGS_CHANNELS) {
      expect(validateInvoke(channel, undefined).ok, channel).toBe(true);
      expect(validateInvoke(channel, {}).ok, channel).toBe(false);
      expect(validateInvoke(channel, { all: true }).ok, channel).toBe(false);
    }
  });

  it('answers the page of the Hive with the snapshot of the monitor, and a clear with the snapshot that follows it', () => {
    const { call, snapshot, clear } = setup();
    expect(call('hive:activity')).toEqual(SNAPSHOT);
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(clear).not.toHaveBeenCalled();

    expect(call('hive:clearActivity')).toEqual({ ...SNAPSHOT, revision: 8 });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(snapshot).toHaveBeenCalledTimes(1);
  });

  it('says how many records are kept and how many tasks that ended are held, and no more than those two numbers: the Privacy page asks it and is not sent the tasks', () => {
    const { call, snapshot, kept, held } = setup();
    expect(call('hive:kept')).toEqual({ kept: 4, held: 2 });
    expect(kept).toHaveBeenCalledTimes(1);
    expect(held).toHaveBeenCalledTimes(1);
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('hands each request to the task manager, and says whether the task took it', () => {
    const { call, control, amend, answer, list } = setup();
    expect(call('hive:control', { taskId: 't1', action: 'pause' })).toEqual({ ok: true });
    expect(control).toHaveBeenCalledWith('t1', 'pause');
    expect(call('hive:amend', { taskId: 't1', text: 'to Sam' })).toEqual({ ok: true });
    expect(amend).toHaveBeenCalledWith('t1', 'to Sam');
    expect(call('hive:answer', { taskId: 't1', questionId: 3, text: null })).toEqual({ ok: true });
    expect(answer).toHaveBeenCalledWith('t1', 3, null);
    expect(call('hive:tasks')).toEqual([VIEW]);
    expect(list).toHaveBeenCalledTimes(1);

    control.mockReturnValueOnce(false);
    answer.mockReturnValueOnce(false);
    expect(call('hive:control', { taskId: 'gone', action: 'cancel' })).toEqual({ ok: false });
    expect(call('hive:answer', { taskId: 'gone', questionId: 1, text: 'x' })).toEqual({
      ok: false,
    });
  });
});
